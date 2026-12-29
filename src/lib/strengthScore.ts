import {
  getScopedLocalStorageItem,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';

export type AthleteSex = 'male' | 'female';

const ATHLETE_SEX_KEY = 'ironbase-athlete-sex';

export function getAthleteSex(): AthleteSex {
  const saved = getScopedLocalStorageItem(ATHLETE_SEX_KEY);
  return saved === 'female' ? 'female' : 'male';
}

export function setAthleteSex(sex: AthleteSex): void {
  setScopedLocalStorageItem(ATHLETE_SEX_KEY, sex);
}

export type StrengthTierKey = 'beginner' | 'novice' | 'intermediate' | 'advanced' | 'elite';

export interface StrengthScoreResult {
  dots: number;
  ipfGl: number;
  relativeRatio: number;
  tier: StrengthTierKey;
}

const DOTS_COEFFICIENTS: Record<
  AthleteSex,
  { minBw: number; maxBw: number; a: number; b: number; c: number; d: number; e: number }
> = {
  male: {
    minBw: 40,
    maxBw: 210,
    a: -0.000001093,
    b: 0.0007391293,
    c: -0.1918759221,
    d: 24.0900756,
    e: -307.75076,
  },
  female: {
    minBw: 40,
    maxBw: 150,
    a: -0.0000010706,
    b: 0.0005158568,
    c: -0.1126655495,
    d: 13.6175032,
    e: -57.96288,
  },
};

// Official IPF GL (Goodlift) 2020 Raw Classic 3-lift coefficients
const IPF_GL_COEFFICIENTS: Record<AthleteSex, { a: number; b: number; c: number }> = {
  male: { a: 1199.72839, b: 1025.18162, c: 0.00921 },
  female: { a: 610.32796, b: 1045.59282, c: 0.03048 },
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

export function calculateDots(
  totalKg: number,
  bodyweightKg: number,
  sex: AthleteSex = 'male',
): number {
  if (!Number.isFinite(totalKg) || !Number.isFinite(bodyweightKg) || totalKg <= 0 || bodyweightKg <= 0) {
    return 0;
  }

  const coeff = DOTS_COEFFICIENTS[sex];
  const bw = Math.min(coeff.maxBw, Math.max(coeff.minBw, bodyweightKg));
  const denom =
    coeff.a * bw ** 4 +
    coeff.b * bw ** 3 +
    coeff.c * bw ** 2 +
    coeff.d * bw +
    coeff.e;

  if (!Number.isFinite(denom) || denom <= 0) return 0;
  return round2((500 / denom) * totalKg);
}

export function calculateIpfGl(
  totalKg: number,
  bodyweightKg: number,
  sex: AthleteSex = 'male',
): number {
  if (!Number.isFinite(totalKg) || !Number.isFinite(bodyweightKg) || totalKg <= 0 || bodyweightKg <= 0) {
    return 0;
  }

  const coeff = IPF_GL_COEFFICIENTS[sex];
  const bw = Math.max(35, bodyweightKg);
  const denom = coeff.a - coeff.b * Math.exp(-coeff.c * bw);

  if (!Number.isFinite(denom) || denom <= 0) return 0;
  return round2((100 / denom) * totalKg);
}

export function calculateRelativeStrength(totalKg: number, bodyweightKg: number): number {
  if (!Number.isFinite(totalKg) || !Number.isFinite(bodyweightKg) || totalKg <= 0 || bodyweightKg <= 0) {
    return 0;
  }
  return round2(totalKg / bodyweightKg);
}

export function classifyDotsTier(dots: number): StrengthTierKey {
  if (!Number.isFinite(dots) || dots < 250) return 'beginner';
  if (dots < 325) return 'novice';
  if (dots < 400) return 'intermediate';
  if (dots < 475) return 'advanced';
  return 'elite';
}

export function calculateStrengthScores(
  totalKg: number,
  bodyweightKg: number,
  sex: AthleteSex = 'male',
): StrengthScoreResult | null {
  if (!Number.isFinite(totalKg) || !Number.isFinite(bodyweightKg) || totalKg <= 0 || bodyweightKg <= 0) {
    return null;
  }

  const dots = calculateDots(totalKg, bodyweightKg, sex);
  const ipfGl = calculateIpfGl(totalKg, bodyweightKg, sex);
  const relativeRatio = calculateRelativeStrength(totalKg, bodyweightKg);
  return {
    dots,
    ipfGl,
    relativeRatio,
    tier: classifyDotsTier(dots),
  };
}
