import { describe, expect, it } from '@jest/globals';

import {
  calibrateReportedRpe,
  computePersonalRpeCalibration,
  getRpeCalibrationInterpretation,
  type RpeCalibrationSample,
} from '@/src/lib/rpeCalibration';

const sample = (overrides: Partial<RpeCalibrationSample>): RpeCalibrationSample => ({
  liftFamily: 'squat',
  actualRpe: 8,
  suggestedRpe: 8,
  avgConfidence: 0.85,
  ...overrides,
});

describe('rpeCalibration', () => {
  it('marks fewer than 3 valid samples as insufficient and filters out low-confidence records', () => {
    const summary = computePersonalRpeCalibration([
      sample({ actualRpe: 7.5, suggestedRpe: 8.5, avgConfidence: 0.82 }),
      sample({ actualRpe: 7.5, suggestedRpe: 8.0, avgConfidence: 0.9 }),
      // Low confidence -> must be excluded
      sample({ actualRpe: 6.0, suggestedRpe: 9.5, avgConfidence: 0.42 }),
      // Missing RPE -> ignored
      sample({ actualRpe: null, suggestedRpe: 8.5, avgConfidence: 0.9 }),
    ]);

    expect(summary.sampleCount).toBe(2);
    expect(summary.excludedLowConfidenceCount).toBe(1);
    expect(summary.reliabilityTier).toBe('insufficient');
    expect(summary.biasDirection).toBe('unknown');
    expect(summary.interpretationZh).toContain('还需至少 1 组');
    expect(summary.interpretationEn).toContain('at least 1 more');
    expect(calibrateReportedRpe(8, summary, 'squat')).toBe(8);
  });

  it('detects consistent underestimation with preliminary and calibrated tiers and per-lift breakdown', () => {
    const records: RpeCalibrationSample[] = [
      // Squat: athlete consistently underestimates by -0.6
      sample({ liftFamily: 'squat', actualRpe: 7.5, suggestedRpe: 8.1 }),
      sample({ liftFamily: 'squat', actualRpe: 8.0, suggestedRpe: 8.6 }),
      sample({ liftFamily: 'squat', actualRpe: 7.0, suggestedRpe: 7.6 }),
      sample({ liftFamily: 'squat', actualRpe: 8.5, suggestedRpe: 9.1 }),
      // Bench: accurate
      sample({ liftFamily: 'bench', actualRpe: 8.0, suggestedRpe: 8.0 }),
      sample({ liftFamily: 'bench', actualRpe: 8.5, suggestedRpe: 8.4 }),
      sample({ liftFamily: 'bench', actualRpe: 7.5, suggestedRpe: 7.6 }),
      // Deadlift: underestimates by -1.0
      sample({ liftFamily: 'deadlift', actualRpe: 7.5, suggestedRpe: 8.5 }),
      sample({ liftFamily: 'deadlift', actualRpe: 8.0, suggestedRpe: 9.0 }),
      sample({ liftFamily: 'deadlift', actualRpe: 7.0, suggestedRpe: 8.0 }),
    ];

    const summary = computePersonalRpeCalibration(records);

    expect(summary.sampleCount).toBe(10);
    expect(summary.reliabilityTier).toBe('calibrated');
    expect(summary.biasDirection).toBe('underestimates');
    expect(summary.meanActualMinusVbt).toBe(-0.54);
    expect(summary.byLift.squat).toMatchObject({
      sampleCount: 4,
      meanActualMinusVbt: -0.6,
      reliabilityTier: 'preliminary',
      biasDirection: 'underestimates',
    });
    expect(summary.byLift.bench).toMatchObject({
      sampleCount: 3,
      meanActualMinusVbt: 0,
      reliabilityTier: 'preliminary',
      biasDirection: 'accurate',
    });
    expect(summary.byLift.deadlift).toMatchObject({
      sampleCount: 3,
      meanActualMinusVbt: -1,
      reliabilityTier: 'preliminary',
      biasDirection: 'underestimates',
    });

    expect(getRpeCalibrationInterpretation(summary, true)).toContain('习惯低估 RPE');
    expect(getRpeCalibrationInterpretation(summary, false)).toContain('underestimate RPE');

    // Squat bias is -0.6 (preliminary shrinkage 0.4 => -0.24 => 8 - (-0.24) = 8.24 -> rounds to 8)
    // Deadlift bias is -1.0 (preliminary shrinkage 0.4 => -0.4 => 8 - (-0.4) = 8.4 -> rounds to 8.5)
    expect(calibrateReportedRpe(8, summary, 'deadlift')).toBe(8.5);
    expect(calibrateReportedRpe(8, summary, 'bench')).toBe(8);
  });

  it('detects overestimation and accurate calibration cleanly', () => {
    const over = computePersonalRpeCalibration([
      { liftFamily: 'squat', actualRpeAtSave: 9.0, vbtSuggestedRpe: 8.0, avgConfidence: 0.85 },
      { liftFamily: 'squat', actualRpeAtSave: 8.5, vbtSuggestedRpe: 7.5, avgConfidence: 0.85 },
      { liftFamily: 'squat', actualRpeAtSave: 9.0, vbtSuggestedRpe: 8.5, avgConfidence: 0.85 },
    ]);

    expect(over.reliabilityTier).toBe('preliminary');
    expect(over.biasDirection).toBe('overestimates');
    expect(over.meanActualMinusVbt).toBeCloseTo(0.83, 2);
    expect(over.interpretationZh).toContain('习惯高估 RPE');
    expect(over.interpretationEn).toContain('overestimate RPE');

    const accurate = computePersonalRpeCalibration([
      sample({ actualRpe: 8.0, suggestedRpe: 8.1 }),
      sample({ actualRpe: 8.5, suggestedRpe: 8.4 }),
      sample({ actualRpe: 7.5, suggestedRpe: 7.5 }),
    ]);

    expect(accurate.biasDirection).toBe('accurate');
    expect(accurate.interpretationZh).toContain('吻合度高');
    expect(accurate.interpretationEn).toContain('align closely');
  });
});
