import { describe, expect, it } from '@jest/globals';

import { generateWarmupRamp } from './warmupGenerator';

describe('warmupGenerator', () => {
  it('builds a 5-step ascending powerlifting ramp for 140kg barbell squat', () => {
    const ramp = generateWarmupRamp({ workingWeightKg: 140 });
    expect(ramp.map((s) => s.weightKg)).toEqual([20, 62.5, 90, 112.5, 125]);
    expect(ramp.map((s) => s.reps)).toEqual([8, 5, 3, 2, 1]);
    expect(ramp.every((s) => s.weightKg < 140)).toBe(true);
  });

  it('omits 90% single for moderate 80kg barbell working weight', () => {
    const ramp = generateWarmupRamp({ workingWeightKg: 80 });
    expect(ramp.map((s) => s.weightKg)).toEqual([20, 35, 52.5, 65]);
    expect(ramp.map((s) => s.reps)).toEqual([8, 5, 3, 2]);
  });

  it('handles lighter dumbbell/accessory loads without bar floor', () => {
    const ramp = generateWarmupRamp({ workingWeightKg: 30, isBarbell: false });
    expect(ramp.map((s) => s.weightKg)).toEqual([15, 22.5]);
    expect(ramp.map((s) => s.reps)).toEqual([8, 4]);
  });

  it('returns empty ramp for invalid or empty-bar working weights', () => {
    expect(generateWarmupRamp({ workingWeightKg: 0 })).toEqual([]);
    expect(generateWarmupRamp({ workingWeightKg: 20 })).toEqual([]);
    expect(generateWarmupRamp({ workingWeightKg: Number.NaN })).toEqual([]);
  });
});
