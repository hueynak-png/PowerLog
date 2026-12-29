import { describe, expect, it } from '@jest/globals';

import {
  calculateDots,
  calculateIpfGl,
  calculateRelativeStrength,
  calculateStrengthScores,
  classifyDotsTier,
} from './strengthScore';

describe('strengthScore (DOTS & IPF GL)', () => {
  it('computes accurate male DOTS and IPF GL points for 600kg @ 83kg BW', () => {
    expect(calculateDots(600, 83, 'male')).toBeCloseTo(405.05, 1);
    expect(calculateIpfGl(600, 83, 'male')).toBeCloseTo(83.06, 1);
    expect(calculateRelativeStrength(600, 83)).toBe(7.23);
  });

  it('computes accurate female DOTS and IPF GL points for 400kg @ 63kg BW', () => {
    expect(calculateDots(400, 63, 'female')).toBeCloseTo(430.21, 1);
    expect(calculateIpfGl(400, 63, 'female')).toBeCloseTo(87.51, 1);
  });

  it('classifies DOTS tiers accurately and guards non-positive/NaN inputs', () => {
    expect(classifyDotsTier(220)).toBe('beginner');
    expect(classifyDotsTier(300)).toBe('novice');
    expect(classifyDotsTier(370)).toBe('intermediate');
    expect(classifyDotsTier(430)).toBe('advanced');
    expect(classifyDotsTier(500)).toBe('elite');

    expect(calculateDots(0, 80, 'male')).toBe(0);
    expect(calculateDots(500, -10, 'male')).toBe(0);
    expect(calculateIpfGl(Number.NaN, 80, 'male')).toBe(0);
    expect(calculateStrengthScores(0, 80, 'male')).toBeNull();
  });

  it('returns combined strength score bundle', () => {
    const score = calculateStrengthScores(600, 83, 'male');
    expect(score).not.toBeNull();
    expect(score?.tier).toBe('advanced');
    expect(score?.dots).toBeGreaterThan(400);
    expect(score?.ipfGl).toBeGreaterThan(80);
  });
});
