/**
 * Bespoke precision-metal design system for PowerLog Strength Milestones.
 *
 * This module is pure data plus tiny, side-effect-free helpers. It defines the
 * machined-metal palettes, silhouette geometry (clip-paths matching the 200×200
 * SVG medal bodies) and per-achievement engraving specs for all 29 milestones
 * in `ACHIEVEMENT_CATALOG`.
 *
 * The aesthetic goal is restrained industrial craft: anodised aluminium,
 * brushed titanium, forged silver, competition gold and IPF crimson — never
 * neon gradients.
 */

/** Outer silhouette family of a medal body. */
export type MedalSilhouette =
  | 'plate'
  | 'shield'
  | 'hex'
  | 'star'
  | 'coin'
  | 'ingot'
  | 'ring';

/** Material finish applied to an unlocked medal. */
export type MedalFinish =
  | 'steel'
  | 'cobalt'
  | 'bronze'
  | 'silver'
  | 'gold'
  | 'crimson'
  | 'obsidian';

/**
 * Full material palette for a single medal finish.
 *
 * `face*` describe the primary metal face gradient (light → mid → dark),
 * `bevel*` the machined chamfer highlights, `rim*` the extruded metallic side
 * thickness, and the `flat*` tokens the refined list-view badge.
 */
export interface MedalPalette {
  faceLight: string;
  faceMid: string;
  faceDark: string;
  bevelLight: string;
  bevelDark: string;
  /** Edge colour of the 3D extruded metallic side wall (highlight). */
  rimEdge: string;
  /** Edge colour of the 3D extruded metallic side wall (shadow). */
  rimEdgeDark: string;
  enamelBg: string;
  enamelStroke: string;
  inkPrimary: string;
  inkSecondary: string;
  accent: string;
  sheenColor: string;
  /** Refined flat badge background (list view). */
  flatBg: string;
  flatBorder: string;
  flatInk: string;
  flatSubInk: string;
}

/** Complete engraving + material spec for one milestone medal. */
export interface MedalDesignSpec {
  id: string;
  silhouette: MedalSilhouette;
  finish: MedalFinish;
  /** Unique engraved serial, e.g. `'IB-BP-060'`. */
  code: string;
  /** Bold embossed centre value, e.g. `'100'`, `'1.5×'`, `'100T'`. */
  centerLabel: string;
  /** Crisp engraved micro-label beneath the value, e.g. `'BENCH · KG'`. */
  subLabel: string;
  /** Tier pips, 1..5. */
  pips: number;
  /** Plate-stack count, 1..5 (plate_club milestones only). */
  plateCount?: number;
}

/* -------------------------------------------------------------------------- */
/* Palettes                                                                    */
/* -------------------------------------------------------------------------- */

/** Material palettes keyed by finish. */
export const MEDAL_PALETTES: Record<MedalFinish, MedalPalette> = {
  steel: {
    faceLight: '#F1F5F9',
    faceMid: '#94A3B8',
    faceDark: '#334155',
    bevelLight: '#FFFFFF',
    bevelDark: '#1E293B',
    rimEdge: '#64748B',
    rimEdgeDark: '#243047',
    enamelBg: '#0F172A',
    enamelStroke: '#283548',
    inkPrimary: '#F8FAFC',
    inkSecondary: '#CBD5E1',
    accent: '#7DD3FC',
    sheenColor: '#FFFFFF',
    flatBg: '#F1F5F9',
    flatBorder: 'rgba(71,85,105,0.28)',
    flatInk: '#334155',
    flatSubInk: '#64748B',
  },
  cobalt: {
    faceLight: '#93C5FD',
    faceMid: '#1D4ED8',
    faceDark: '#0F1E4A',
    bevelLight: '#DBEAFE',
    bevelDark: '#0A1330',
    rimEdge: '#1E40AF',
    rimEdgeDark: '#0F1D44',
    enamelBg: '#091433',
    enamelStroke: '#1E3A8A',
    inkPrimary: '#F8FAFC',
    inkSecondary: '#BFDBFE',
    accent: '#93C5FD',
    sheenColor: '#DBEAFE',
    flatBg: '#EFF4FF',
    flatBorder: 'rgba(37,99,235,0.30)',
    flatInk: '#1D4ED8',
    flatSubInk: '#64748B',
  },
  bronze: {
    faceLight: '#F3CFA4',
    faceMid: '#B56B2D',
    faceDark: '#572B0E',
    bevelLight: '#FEF0D9',
    bevelDark: '#3B1B07',
    rimEdge: '#995523',
    rimEdgeDark: '#46210B',
    enamelBg: '#1F1107',
    enamelStroke: '#4D2810',
    inkPrimary: '#FFF7ED',
    inkSecondary: '#FCD9B6',
    accent: '#FBBF24',
    sheenColor: '#FEF0D9',
    flatBg: '#FBF1E7',
    flatBorder: 'rgba(146,79,32,0.30)',
    flatInk: '#8A4A1E',
    flatSubInk: '#78716C',
  },
  silver: {
    faceLight: '#FFFFFF',
    faceMid: '#CBD5E1',
    faceDark: '#475569',
    bevelLight: '#FFFFFF',
    bevelDark: '#1E293B',
    rimEdge: '#94A3B8',
    rimEdgeDark: '#334155',
    enamelBg: '#111827',
    enamelStroke: '#334155',
    inkPrimary: '#FFFFFF',
    inkSecondary: '#E2E8F0',
    accent: '#E2E8F0',
    sheenColor: '#FFFFFF',
    flatBg: '#F8FAFC',
    flatBorder: 'rgba(100,116,139,0.28)',
    flatInk: '#334155',
    flatSubInk: '#64748B',
  },
  gold: {
    faceLight: '#FEF08A',
    faceMid: '#CA8A04',
    faceDark: '#6B4206',
    bevelLight: '#FEF9C3',
    bevelDark: '#422503',
    rimEdge: '#B27A08',
    rimEdgeDark: '#5B3704',
    enamelBg: '#1C1304',
    enamelStroke: '#523407',
    inkPrimary: '#FFFBEB',
    inkSecondary: '#FDE68A',
    accent: '#FDE047',
    sheenColor: '#FEF9C3',
    flatBg: '#FDF8E7',
    flatBorder: 'rgba(184,128,26,0.32)',
    flatInk: '#8A5A0A',
    flatSubInk: '#7C6B45',
  },
  crimson: {
    faceLight: '#FDA4AF',
    faceMid: '#BE123C',
    faceDark: '#580B1C',
    bevelLight: '#FFE4E6',
    bevelDark: '#380612',
    rimEdge: '#9F1239',
    rimEdgeDark: '#4C0A18',
    enamelBg: '#1F070E',
    enamelStroke: '#540D1E',
    inkPrimary: '#FFF1F2',
    inkSecondary: '#FECDD3',
    accent: '#FDA4AF',
    sheenColor: '#FFE4E6',
    flatBg: '#FDF1F2',
    flatBorder: 'rgba(159,18,57,0.30)',
    flatInk: '#9F1239',
    flatSubInk: '#78716C',
  },
  obsidian: {
    faceLight: '#94A3B8',
    faceMid: '#1E2536',
    faceDark: '#06080E',
    bevelLight: '#E2E8F0',
    bevelDark: '#04060A',
    rimEdge: '#334155',
    rimEdgeDark: '#0B101A',
    enamelBg: '#06080E',
    enamelStroke: '#252F44',
    inkPrimary: '#F8FAFC',
    inkSecondary: '#94A3B8',
    accent: '#E2E8F0',
    sheenColor: '#E2E8F0',
    flatBg: '#ECEFF5',
    flatBorder: 'rgba(15,23,42,0.22)',
    flatInk: '#1E2536',
    flatSubInk: '#64748B',
  },
};

/**
 * Raw, unpolished matte machined-iron palette used for locked milestones.
 *
 * Locked medals intentionally read as unengraved blanks: same geometry, no
 * anodising, no sheen.
 */
export function getLockedMedalPalette(isDark: boolean): MedalPalette {
  if (isDark) {
    return {
      faceLight: '#2E374A',
      faceMid: '#1C2334',
      faceDark: '#0E1320',
      bevelLight: '#485670',
      bevelDark: '#0A0E17',
      rimEdge: '#262F42',
      rimEdgeDark: '#0C111B',
      enamelBg: '#101622',
      enamelStroke: '#2A354B',
      inkPrimary: '#96A6C0',
      inkSecondary: '#6C7D98',
      accent: '#7C8BA4',
      sheenColor: '#3F4C64',
      flatBg: '#181F2E',
      flatBorder: 'rgba(255,255,255,0.12)',
      flatInk: '#96A6C0',
      flatSubInk: '#6C7D98',
    };
  }

  return {
    faceLight: '#E9EEF6',
    faceMid: '#CCD4E2',
    faceDark: '#9AA7BB',
    bevelLight: '#F4F7FB',
    bevelDark: '#7D8AA1',
    rimEdge: '#909DB2',
    rimEdgeDark: '#65738A',
    enamelBg: '#D5DCE8',
    enamelStroke: '#AAB6C8',
    inkPrimary: '#3E4B61',
    inkSecondary: '#5D6B83',
    accent: '#8A97AC',
    sheenColor: '#EEF2F8',
    flatBg: '#EDF0F6',
    flatBorder: 'rgba(15,23,42,0.10)',
    flatInk: '#4D5B72',
    flatSubInk: '#64748B',
  };
}

/* -------------------------------------------------------------------------- */
/* Per-milestone design specs                                                  */
/* -------------------------------------------------------------------------- */

/** Engraving + material spec for every milestone, keyed by achievement id. */
export const MEDAL_DESIGN_BY_ID: Record<string, MedalDesignSpec> = {
  // -------------------------------------------------------------------------
  // plate_club
  // -------------------------------------------------------------------------
  bench_60: {
    id: 'bench_60',
    silhouette: 'plate',
    finish: 'steel',
    code: 'IB-BP-060',
    centerLabel: '60',
    subLabel: 'BENCH · KG',
    pips: 1,
    plateCount: 1,
  },
  bench_100: {
    id: 'bench_100',
    silhouette: 'plate',
    finish: 'cobalt',
    code: 'IB-BP-100',
    centerLabel: '100',
    subLabel: 'BENCH · KG',
    pips: 2,
    plateCount: 2,
  },
  bench_140: {
    id: 'bench_140',
    silhouette: 'plate',
    finish: 'gold',
    code: 'IB-BP-140',
    centerLabel: '140',
    subLabel: 'BENCH · KG',
    pips: 3,
    plateCount: 3,
  },
  squat_100: {
    id: 'squat_100',
    silhouette: 'plate',
    finish: 'cobalt',
    code: 'IB-SQ-100',
    centerLabel: '100',
    subLabel: 'SQUAT · KG',
    pips: 2,
    plateCount: 2,
  },
  squat_140: {
    id: 'squat_140',
    silhouette: 'plate',
    finish: 'gold',
    code: 'IB-SQ-140',
    centerLabel: '140',
    subLabel: 'SQUAT · KG',
    pips: 3,
    plateCount: 3,
  },
  squat_180: {
    id: 'squat_180',
    silhouette: 'plate',
    finish: 'crimson',
    code: 'IB-SQ-180',
    centerLabel: '180',
    subLabel: 'SQUAT · KG',
    pips: 4,
    plateCount: 4,
  },
  deadlift_140: {
    id: 'deadlift_140',
    silhouette: 'plate',
    finish: 'gold',
    code: 'IB-DL-140',
    centerLabel: '140',
    subLabel: 'DEADLIFT',
    pips: 3,
    plateCount: 3,
  },
  deadlift_180: {
    id: 'deadlift_180',
    silhouette: 'plate',
    finish: 'crimson',
    code: 'IB-DL-180',
    centerLabel: '180',
    subLabel: 'DEADLIFT',
    pips: 4,
    plateCount: 4,
  },
  deadlift_220: {
    id: 'deadlift_220',
    silhouette: 'plate',
    finish: 'obsidian',
    code: 'IB-DL-220',
    centerLabel: '220',
    subLabel: 'DEADLIFT',
    pips: 5,
    plateCount: 5,
  },

  // -------------------------------------------------------------------------
  // sbd_total
  // -------------------------------------------------------------------------
  sbd_300: {
    id: 'sbd_300',
    silhouette: 'shield',
    finish: 'bronze',
    code: 'IB-SBD-300',
    centerLabel: '300',
    subLabel: 'SBD · KG',
    pips: 1,
  },
  sbd_454: {
    id: 'sbd_454',
    silhouette: 'shield',
    finish: 'silver',
    code: 'IB-SBD-454',
    centerLabel: '1000',
    subLabel: 'LB CLUB',
    pips: 2,
  },
  sbd_600: {
    id: 'sbd_600',
    silhouette: 'shield',
    finish: 'gold',
    code: 'IB-SBD-600',
    centerLabel: '600',
    subLabel: 'SBD · KG',
    pips: 3,
  },

  // -------------------------------------------------------------------------
  // relative_strength
  // -------------------------------------------------------------------------
  rel_bench_1_0: {
    id: 'rel_bench_1_0',
    silhouette: 'hex',
    finish: 'steel',
    code: 'IB-BW-10',
    centerLabel: '1.0×',
    subLabel: 'BENCH BW',
    pips: 1,
  },
  rel_squat_1_5: {
    id: 'rel_squat_1_5',
    silhouette: 'hex',
    finish: 'cobalt',
    code: 'IB-BW-15',
    centerLabel: '1.5×',
    subLabel: 'SQUAT BW',
    pips: 2,
  },
  rel_deadlift_2_0: {
    id: 'rel_deadlift_2_0',
    silhouette: 'hex',
    finish: 'gold',
    code: 'IB-BW-20',
    centerLabel: '2.0×',
    subLabel: 'DEAD BW',
    pips: 3,
  },

  // -------------------------------------------------------------------------
  // dots_tier
  // -------------------------------------------------------------------------
  dots_250: {
    id: 'dots_250',
    silhouette: 'star',
    finish: 'steel',
    code: 'IB-DOTS-250',
    centerLabel: '250',
    subLabel: 'DOTS',
    pips: 1,
  },
  dots_325: {
    id: 'dots_325',
    silhouette: 'star',
    finish: 'cobalt',
    code: 'IB-DOTS-325',
    centerLabel: '325',
    subLabel: 'DOTS',
    pips: 2,
  },
  dots_400: {
    id: 'dots_400',
    silhouette: 'star',
    finish: 'gold',
    code: 'IB-DOTS-400',
    centerLabel: '400',
    subLabel: 'DOTS',
    pips: 3,
  },
  dots_475: {
    id: 'dots_475',
    silhouette: 'star',
    finish: 'obsidian',
    code: 'IB-DOTS-475',
    centerLabel: '475',
    subLabel: 'DOTS',
    pips: 4,
  },

  // -------------------------------------------------------------------------
  // sessions
  // -------------------------------------------------------------------------
  sessions_1: {
    id: 'sessions_1',
    silhouette: 'coin',
    finish: 'steel',
    code: 'IB-SES-001',
    centerLabel: '01',
    subLabel: 'SESSION',
    pips: 1,
  },
  sessions_10: {
    id: 'sessions_10',
    silhouette: 'coin',
    finish: 'bronze',
    code: 'IB-SES-010',
    centerLabel: '10',
    subLabel: 'SESSIONS',
    pips: 2,
  },
  sessions_50: {
    id: 'sessions_50',
    silhouette: 'coin',
    finish: 'silver',
    code: 'IB-SES-050',
    centerLabel: '50',
    subLabel: 'SESSIONS',
    pips: 3,
  },
  sessions_100: {
    id: 'sessions_100',
    silhouette: 'coin',
    finish: 'gold',
    code: 'IB-SES-100',
    centerLabel: '100',
    subLabel: 'SESSIONS',
    pips: 4,
  },

  // -------------------------------------------------------------------------
  // tonnage
  // -------------------------------------------------------------------------
  tonnage_10t: {
    id: 'tonnage_10t',
    silhouette: 'ingot',
    finish: 'bronze',
    code: 'IB-TON-010',
    centerLabel: '10T',
    subLabel: 'TONNAGE',
    pips: 1,
  },
  tonnage_100t: {
    id: 'tonnage_100t',
    silhouette: 'ingot',
    finish: 'silver',
    code: 'IB-TON-100',
    centerLabel: '100T',
    subLabel: 'TONNAGE',
    pips: 2,
  },
  tonnage_500t: {
    id: 'tonnage_500t',
    silhouette: 'ingot',
    finish: 'obsidian',
    code: 'IB-TON-500',
    centerLabel: '500T',
    subLabel: 'TONNAGE',
    pips: 3,
  },

  // -------------------------------------------------------------------------
  // consistency
  // -------------------------------------------------------------------------
  streak_weeks_4: {
    id: 'streak_weeks_4',
    silhouette: 'ring',
    finish: 'cobalt',
    code: 'IB-WK-004',
    centerLabel: '4W',
    subLabel: 'RHYTHM',
    pips: 1,
  },
  streak_weeks_12: {
    id: 'streak_weeks_12',
    silhouette: 'ring',
    finish: 'silver',
    code: 'IB-WK-012',
    centerLabel: '12W',
    subLabel: 'RHYTHM',
    pips: 2,
  },
  streak_weeks_26: {
    id: 'streak_weeks_26',
    silhouette: 'ring',
    finish: 'gold',
    code: 'IB-WK-026',
    centerLabel: '26W',
    subLabel: 'RHYTHM',
    pips: 3,
  },
};

/** Fallback spec used when an unknown achievement id is requested. */
const FALLBACK_MEDAL_SPEC: MedalDesignSpec = {
  id: 'unknown',
  silhouette: 'coin',
  finish: 'steel',
  code: 'IB-XXX-000',
  centerLabel: '—',
  subLabel: 'MILESTONE',
  pips: 1,
};

/* -------------------------------------------------------------------------- */
/* Geometry                                                                    */
/* -------------------------------------------------------------------------- */

const SILHOUETTE_CLIP_PATHS: Record<MedalSilhouette, string> = {
  plate: 'circle(48% at 50% 50%)',
  coin: 'circle(48% at 50% 50%)',
  ring: 'circle(48% at 50% 50%)',
  hex: 'polygon(50% 3%, 91% 26.5%, 91% 73.5%, 50% 97%, 9% 73.5%, 9% 26.5%)',
  shield: 'polygon(50% 3%, 88% 15%, 88% 58%, 50% 97%, 12% 58%, 12% 15%)',
  star:
    'polygon(50% 3%, 68% 10%, 84% 16%, 90% 32%, 97% 50%, 90% 68%, 84% 84%, 68% 90%, 50% 97%, 32% 90%, 16% 84%, 10% 68%, 3% 50%, 10% 32%, 16% 16%, 32% 10%)',
  ingot:
    'polygon(22% 5%, 78% 5%, 95% 22%, 95% 78%, 78% 95%, 22% 95%, 5% 78%, 5% 22%)',
};

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

/** Safe lookup of a medal design spec; falls back to a steel coin. */
export function getMedalDesignSpec(id: string): MedalDesignSpec {
  const spec = MEDAL_DESIGN_BY_ID[id];
  if (spec) {
    return spec;
  }
  return { ...FALLBACK_MEDAL_SPEC, id };
}

/**
 * Resolve the palette to render for a milestone in its current lock state.
 *
 * Locked medals always render as raw unpolished iron; unlocked medals render
 * in their bespoke finish.
 */
export function resolveMedalPalette(
  spec: MedalDesignSpec,
  unlocked: boolean,
  isDark: boolean,
): MedalPalette {
  if (!unlocked) {
    return getLockedMedalPalette(isDark);
  }
  return MEDAL_PALETTES[spec.finish];
}

/**
 * Exact CSS `clip-path` matching the 200×200 SVG outer geometry for a
 * silhouette family. Used for flat list-view badges and masked highlights.
 */
export function getSilhouetteClipPath(silhouette: MedalSilhouette): string {
  return SILHOUETTE_CLIP_PATHS[silhouette];
}
