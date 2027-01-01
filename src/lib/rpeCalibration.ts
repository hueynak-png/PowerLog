import type { FormLiftFamily, SetFormAnalysisRecord } from '@/src/domain/types';

export type CalibrationLiftFamily = 'squat' | 'bench' | 'deadlift';
export type RpeReliabilityTier = 'insufficient' | 'preliminary' | 'calibrated';
export type RpeBiasDirection = 'underestimates' | 'overestimates' | 'accurate' | 'unknown';

export interface RpeCalibrationSample {
  liftFamily: FormLiftFamily | string;
  actualRpe?: number | null;
  actualRpeAtSave?: number | null;
  suggestedRpe?: number | null;
  vbtSuggestedRpe?: number | null;
  avgConfidence?: number | null;
  calibrated?: boolean;
  analyzedAt?: string;
}

export interface LiftRpeCalibration {
  liftFamily: CalibrationLiftFamily;
  sampleCount: number;
  meanActualMinusVbt: number | null;
  meanAbsoluteError: number | null;
  reliabilityTier: RpeReliabilityTier;
  biasDirection: RpeBiasDirection;
}

export interface RpeCalibrationSummary {
  sampleCount: number;
  excludedLowConfidenceCount: number;
  meanActualMinusVbt: number | null;
  meanAbsoluteError: number | null;
  reliabilityTier: RpeReliabilityTier;
  biasDirection: RpeBiasDirection;
  byLift: Record<CalibrationLiftFamily, LiftRpeCalibration>;
  interpretationZh: string;
  interpretationEn: string;
}

export interface RpeCalibrationOptions {
  minConfidence?: number;
  preliminaryMinSamples?: number;
  calibratedMinSamples?: number;
  biasThreshold?: number;
}

const DEFAULT_MIN_CONFIDENCE = 0.6;
const DEFAULT_PRELIMINARY_MIN_SAMPLES = 3;
const DEFAULT_CALIBRATED_MIN_SAMPLES = 8;
const DEFAULT_BIAS_THRESHOLD = 0.35;
const CALIBRATION_LIFTS: readonly CalibrationLiftFamily[] = ['squat', 'bench', 'deadlift'];

const isValidRpe = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 5 && value <= 10;

const roundTo = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

const classifyReliability = (
  count: number,
  preliminaryMin: number,
  calibratedMin: number,
): RpeReliabilityTier => {
  if (count >= calibratedMin) return 'calibrated';
  if (count >= preliminaryMin) return 'preliminary';
  return 'insufficient';
};

const classifyBiasDirection = (
  meanBias: number | null,
  tier: RpeReliabilityTier,
  threshold: number,
): RpeBiasDirection => {
  if (tier === 'insufficient' || meanBias === null) return 'unknown';
  if (meanBias <= -threshold) return 'underestimates';
  if (meanBias >= threshold) return 'overestimates';
  return 'accurate';
};

const computeLiftMetrics = (
  liftFamily: CalibrationLiftFamily,
  diffs: readonly number[],
  preliminaryMin: number,
  calibratedMin: number,
  threshold: number,
): LiftRpeCalibration => {
  const sampleCount = diffs.length;
  const reliabilityTier = classifyReliability(sampleCount, preliminaryMin, calibratedMin);
  if (sampleCount === 0) {
    return {
      liftFamily,
      sampleCount: 0,
      meanActualMinusVbt: null,
      meanAbsoluteError: null,
      reliabilityTier,
      biasDirection: 'unknown',
    };
  }

  const meanActualMinusVbt = roundTo(
    diffs.reduce((sum, diff) => sum + diff, 0) / sampleCount,
    2,
  );
  const meanAbsoluteError = roundTo(
    diffs.reduce((sum, diff) => sum + Math.abs(diff), 0) / sampleCount,
    2,
  );

  return {
    liftFamily,
    sampleCount,
    meanActualMinusVbt,
    meanAbsoluteError,
    reliabilityTier,
    biasDirection: classifyBiasDirection(meanActualMinusVbt, reliabilityTier, threshold),
  };
};

const buildInterpretation = (params: {
  sampleCount: number;
  preliminaryMin: number;
  meanActualMinusVbt: number | null;
  meanAbsoluteError: number | null;
  reliabilityTier: RpeReliabilityTier;
  biasDirection: RpeBiasDirection;
}): { zh: string; en: string } => {
  const {
    sampleCount,
    preliminaryMin,
    meanActualMinusVbt,
    meanAbsoluteError,
    reliabilityTier,
    biasDirection,
  } = params;

  if (reliabilityTier === 'insufficient' || meanActualMinusVbt === null) {
    const needed = Math.max(1, preliminaryMin - sampleCount);
    return {
      zh: `还需至少 ${needed} 组带主观 RPE 的测速记录，即可生成个人 RPE 校准画像。`,
      en: `Log at least ${needed} more VBT-linked set${needed === 1 ? '' : 's'} with subjective RPE to build your personal RPE calibration.`,
    };
  }

  const absBias = Math.abs(meanActualMinusVbt).toFixed(1);
  const preliminaryTagZh = reliabilityTier === 'preliminary' ? '（初步样本）' : '';
  const preliminaryTagEn = reliabilityTier === 'preliminary' ? ' (preliminary)' : '';

  if (biasDirection === 'underestimates') {
    return {
      zh: `你习惯低估 RPE 约 ${absBias} 分${preliminaryTagZh}，加重前建议结合实测掉速确认余量。`,
      en: `You tend to underestimate RPE by ~${absBias}${preliminaryTagEn} — verify bar speed before adding load.`,
    };
  }

  if (biasDirection === 'overestimates') {
    return {
      zh: `你习惯高估 RPE 约 ${absBias} 分${preliminaryTagZh}，实测杠速往往仍有额外余量。`,
      en: `You tend to overestimate RPE by ~${absBias}${preliminaryTagEn} — bar speed typically shows more reps in reserve.`,
    };
  }

  const maeStr = (meanAbsoluteError ?? Math.abs(meanActualMinusVbt)).toFixed(1);
  return {
    zh: `你的主观 RPE 评估与 VBT 速度吻合度高${preliminaryTagZh}（平均误差约 ${maeStr} 分）。`,
    en: `Your subjective RPE ratings align closely with VBT bar speed${preliminaryTagEn} (mean error ~${maeStr}).`,
  };
};

/**
 * Computes a personal RPE calibration profile comparing independent athlete-reported
 * RPE (`actualRpe` / `actualRpeAtSave`) against VBT-derived RPE (`suggestedRpe` / `vbtSuggestedRpe`),
 * filtering out low-confidence tracking samples.
 */
export const computePersonalRpeCalibration = (
  records: readonly (SetFormAnalysisRecord | RpeCalibrationSample)[],
  options?: RpeCalibrationOptions,
): RpeCalibrationSummary => {
  const minConfidence = options?.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const preliminaryMin = options?.preliminaryMinSamples ?? DEFAULT_PRELIMINARY_MIN_SAMPLES;
  const calibratedMin = options?.calibratedMinSamples ?? DEFAULT_CALIBRATED_MIN_SAMPLES;
  const biasThreshold = options?.biasThreshold ?? DEFAULT_BIAS_THRESHOLD;

  const allDiffs: number[] = [];
  const liftDiffs: Record<CalibrationLiftFamily, number[]> = {
    squat: [],
    bench: [],
    deadlift: [],
  };
  let excludedLowConfidenceCount = 0;

  for (const record of records) {
    const sample = record as RpeCalibrationSample;
    const actualRpe = sample.actualRpe ?? sample.actualRpeAtSave;
    const vbtRpe = sample.suggestedRpe ?? sample.vbtSuggestedRpe;

    if (!isValidRpe(actualRpe) || !isValidRpe(vbtRpe)) {
      continue;
    }

    if (
      typeof sample.avgConfidence === 'number' &&
      Number.isFinite(sample.avgConfidence) &&
      sample.avgConfidence < minConfidence
    ) {
      excludedLowConfidenceCount += 1;
      continue;
    }

    const diff = actualRpe - vbtRpe;
    allDiffs.push(diff);

    const family = String(sample.liftFamily).toLowerCase();
    if (family === 'squat' || family === 'bench' || family === 'deadlift') {
      liftDiffs[family].push(diff);
    }
  }

  const sampleCount = allDiffs.length;
  const reliabilityTier = classifyReliability(sampleCount, preliminaryMin, calibratedMin);
  const meanActualMinusVbt =
    sampleCount > 0
      ? roundTo(allDiffs.reduce((sum, d) => sum + d, 0) / sampleCount, 2)
      : null;
  const meanAbsoluteError =
    sampleCount > 0
      ? roundTo(allDiffs.reduce((sum, d) => sum + Math.abs(d), 0) / sampleCount, 2)
      : null;
  const biasDirection = classifyBiasDirection(meanActualMinusVbt, reliabilityTier, biasThreshold);

  const byLift = {
    squat: computeLiftMetrics('squat', liftDiffs.squat, preliminaryMin, calibratedMin, biasThreshold),
    bench: computeLiftMetrics('bench', liftDiffs.bench, preliminaryMin, calibratedMin, biasThreshold),
    deadlift: computeLiftMetrics(
      'deadlift',
      liftDiffs.deadlift,
      preliminaryMin,
      calibratedMin,
      biasThreshold,
    ),
  };

  const { zh, en } = buildInterpretation({
    sampleCount,
    preliminaryMin,
    meanActualMinusVbt,
    meanAbsoluteError,
    reliabilityTier,
    biasDirection,
  });

  return {
    sampleCount,
    excludedLowConfidenceCount,
    meanActualMinusVbt,
    meanAbsoluteError,
    reliabilityTier,
    biasDirection,
    byLift,
    interpretationZh: zh,
    interpretationEn: en,
  };
};

export const getRpeCalibrationInterpretation = (
  summary: RpeCalibrationSummary,
  isZh: boolean,
): string => (isZh ? summary.interpretationZh : summary.interpretationEn);

/**
 * Applies a bounded shrinkage correction to an athlete-reported RPE based on
 * their calibrated VBT bias (subtracting signed `actual - vbt` bias).
 * Returns the original RPE unchanged when calibration data is insufficient.
 */
export const calibrateReportedRpe = (
  reportedRpe: number,
  summary: RpeCalibrationSummary,
  liftFamily?: CalibrationLiftFamily,
): number => {
  if (!Number.isFinite(reportedRpe)) return reportedRpe;

  const liftEntry = liftFamily && CALIBRATION_LIFTS.includes(liftFamily)
    ? summary.byLift[liftFamily]
    : null;

  const activeSource =
    liftEntry && liftEntry.reliabilityTier !== 'insufficient' && liftEntry.meanActualMinusVbt !== null
      ? liftEntry
      : summary;

  if (
    activeSource.reliabilityTier === 'insufficient' ||
    activeSource.meanActualMinusVbt === null
  ) {
    return reportedRpe;
  }

  const shrinkage = activeSource.reliabilityTier === 'calibrated' ? 0.75 : 0.4;
  const boundedCorrection = Math.max(-1.0, Math.min(1.0, activeSource.meanActualMinusVbt * shrinkage));
  const adjusted = reportedRpe - boundedCorrection;
  return Math.max(5, Math.min(10, Math.round(adjusted * 2) / 2));
};
