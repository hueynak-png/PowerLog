import { describe, expect, it } from '@jest/globals';

import calculateE1rm, {
  calculateE1rmBrzycki,
  calculateE1rmEpley,
  calculateE1rmRpe,
  calculateE1rmRts,
  getDefaultPlateIncrement,
  getRtsPercent,
  isReliableE1rmSet,
  roundToPlateIncrement,
} from '@/src/lib/e1rm';

describe('e1rm', () => {
  it('calculates Epley 1RM for 100kg x 5', () => {
    expect(calculateE1rm(100, 5)).toBeCloseTo(116.67, 2);
    expect(calculateE1rmEpley(100, 5)).toBeCloseTo(116.67, 2);
  });

  it('returns weight for a single rep', () => {
    expect(calculateE1rm(100, 1)).toBe(100);
    expect(calculateE1rmBrzycki(100, 1)).toBe(100);
  });

  it('calculates Brzycki 1RM for 100kg x 5', () => {
    expect(calculateE1rmBrzycki(100, 5)).toBeCloseTo(112.5, 2);
  });

  it('returns 0 for zero weight', () => {
    expect(calculateE1rm(0, 5)).toBe(0);
  });

  it('returns 0 for zero reps', () => {
    expect(calculateE1rm(100, 0)).toBe(0);
  });

  it('returns 0 for negative weight or reps', () => {
    expect(calculateE1rm(-100, 5)).toBe(0);
    expect(calculateE1rm(100, -5)).toBe(0);
    expect(calculateE1rmEpley(-100, 5)).toBe(0);
    expect(calculateE1rmBrzycki(100, -5)).toBe(0);
  });

  it('calculates approximate 1RM for 140kg x 3', () => {
    expect(calculateE1rm(140, 3)).toBeCloseTo(154, 0);
  });

  it('uses Epley as the default calculateE1rm implementation', () => {
    expect(calculateE1rm(120, 4)).toBe(calculateE1rmEpley(120, 4));
  });

  it('adjusts e1RM using the RTS RPE matrix', () => {
    expect(calculateE1rmRpe(127.5, 1, 8)).toBeCloseTo(138.29, 2);
    expect(calculateE1rmRpe(127.5, 1, 10)).toBe(127.5);
    expect(calculateE1rmRpe(127.5, 1, null)).toBe(127.5);
    expect(calculateE1rmRpe(115, 4, 7.5)).toBeCloseTo(139.56, 2);
  });

  it('returns exact RTS percentages from the table', () => {
    expect(getRtsPercent(1, 10)).toBe(1);
    expect(getRtsPercent(1, 8)).toBe(0.922);
    expect(getRtsPercent(4, 7.5)).toBe(0.824);
    expect(getRtsPercent(10, 6)).toBe(0.626);
  });

  it('interpolates fractional RPE values', () => {
    expect(getRtsPercent(3, 7.25)).toBeCloseTo(0.8435, 5);
  });

  it('returns null for out-of-range RTS lookup inputs', () => {
    expect(getRtsPercent(11, 5.5)).toBeNull();
  });

  it('falls back to Epley with RIR for calculateE1rmRts beyond 10 reps', () => {
    expect(calculateE1rmRts(100, 11, 8)).toBeCloseTo(143.33, 2);
  });

  it('identifies reliable e1RM sets', () => {
    expect(isReliableE1rmSet(3, 8)).toBe(true);
    expect(isReliableE1rmSet(6, 7)).toBe(true);
    expect(isReliableE1rmSet(5, null)).toBe(true);

    expect(isReliableE1rmSet(8, 8)).toBe(false);
    expect(isReliableE1rmSet(4, 6)).toBe(false);
    expect(isReliableE1rmSet(6, null)).toBe(false);
    expect(isReliableE1rmSet(0, 8)).toBe(false);
  });

  it('rounds to the nearest plate increment', () => {
    expect(roundToPlateIncrement(101.2)).toBeCloseTo(100, 5);
    expect(roundToPlateIncrement(102.4, 2.5)).toBeCloseTo(102.5, 5);
    expect(roundToPlateIncrement(101.3, 1.25)).toBeCloseTo(101.25, 5);
  });

  it('returns the default plate increment', () => {
    expect(getDefaultPlateIncrement()).toBe(2.5);
    expect(getDefaultPlateIncrement('bench', 1.25)).toBe(1.25);
    expect(getDefaultPlateIncrement('squat', 0)).toBe(2.5);
  });
});
