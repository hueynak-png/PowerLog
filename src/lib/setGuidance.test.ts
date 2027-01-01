import { describe, expect, it } from '@jest/globals';

import type { SetFormAnalysisRecord, WorkoutSet } from '@/src/domain/types';
import {
  buildSetPerformanceEvidence,
  getPhaseDefaultTargetRpe,
  getSetLoadGuidance,
} from '@/src/lib/setGuidance';

const buildSet = (overrides: Partial<WorkoutSet>): WorkoutSet => ({
  id: 'set-1',
  workoutExerciseId: 'we-1',
  setNumber: 1,
  completed: true,
  isWarmup: false,
  ...overrides,
});

describe('setGuidance', () => {
  describe('getPhaseDefaultTargetRpe', () => {
    it('maps every CyclePhase and undefined accurately', () => {
      expect(getPhaseDefaultTargetRpe('deload')).toBe(6);
      expect(getPhaseDefaultTargetRpe('entry')).toBe(7);
      expect(getPhaseDefaultTargetRpe('maintenance')).toBe(7);
      expect(getPhaseDefaultTargetRpe('accumulation')).toBe(7.5);
      expect(getPhaseDefaultTargetRpe('intensification')).toBe(8);
      expect(getPhaseDefaultTargetRpe('peak')).toBe(8.5);
      expect(getPhaseDefaultTargetRpe('test')).toBe(9);
      expect(getPhaseDefaultTargetRpe(undefined)).toBeNull();
    });
  });

  describe('pain and empty/no-RPE edge cases', () => {
    it('returns highest-priority pain stop alert even when no sets have RPE', () => {
      const guidance = getSetLoadGuidance([], { hasPain: true, painNote: 'Shoulder pinch' });

      expect(guidance).toMatchObject({
        action: 'stop',
        severity: 'alert',
        adjustmentPercent: -10,
      });
    });

    it('returns null when no completed working sets exist', () => {
      expect(getSetLoadGuidance([])).toBeNull();
      expect(getSetLoadGuidance([buildSet({ isWarmup: true, actualRpe: 9 })])).toBeNull();
      expect(getSetLoadGuidance([buildSet({ completed: false, actualRpe: 9 })])).toBeNull();
    });

    it('handles completed working sets without RPE based on rep deficit', () => {
      expect(getSetLoadGuidance([buildSet({ plannedReps: 5, actualReps: 5 })])).toBeNull();
      expect(getSetLoadGuidance([buildSet({ plannedReps: 5, actualReps: 4 })])).toMatchObject({
        action: 'reduce',
        severity: 'warning',
        adjustmentPercent: -5,
      });
      expect(getSetLoadGuidance([buildSet({ plannedReps: 5, actualReps: 3 })])).toMatchObject({
        action: 'stop',
        severity: 'alert',
        adjustmentPercent: -7.5,
      });
    });

    it('does not blindly default targetRpe to 8 when plannedRpe and phase are omitted', () => {
      expect(getSetLoadGuidance([buildSet({ actualRpe: 9 })])).toMatchObject({
        action: 'hold',
        adjustmentPercent: 0,
      });
      expect(getSetLoadGuidance([buildSet({ actualRpe: 6 })])).toMatchObject({
        action: 'hold',
        adjustmentPercent: 0,
      });
      expect(getSetLoadGuidance([buildSet({ actualRpe: 9.5 })])).toMatchObject({
        action: 'stop',
        severity: 'alert',
        adjustmentPercent: -7.5,
      });
    });
  });

  describe('STOP rules', () => {
    it('stops on 2+ missed reps or zero actual reps when plannedReps >= 1', () => {
      expect(
        getSetLoadGuidance([buildSet({ plannedReps: 5, actualReps: 3, plannedRpe: 8, actualRpe: 8 })]),
      ).toMatchObject({ action: 'stop', severity: 'alert', adjustmentPercent: -7.5 });

      expect(
        getSetLoadGuidance([buildSet({ plannedReps: 1, actualReps: 0, plannedRpe: 9, actualRpe: 9 })]),
      ).toMatchObject({ action: 'stop', severity: 'alert', adjustmentPercent: -7.5 });
    });

    it('stops on two consecutive hard sets for non-accessory lifts using setNumber order', () => {
      const sets = [
        buildSet({ id: '2', setNumber: 2, actualRpe: 9 }),
        buildSet({ id: '1', setNumber: 1, actualRpe: 9 }),
      ];

      expect(getSetLoadGuidance(sets, { currentPhase: 'intensification' })).toMatchObject({
        action: 'stop',
        severity: 'alert',
        adjustmentPercent: -7.5,
      });
    });

    it('only stops accessory after two hard sets when reps are missed or RPE is 10', () => {
      const twoHardNoMiss = [
        buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9, plannedReps: 10, actualReps: 10 }),
        buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 9, plannedReps: 10, actualReps: 10 }),
      ];
      expect(getSetLoadGuidance(twoHardNoMiss, { exerciseRole: 'accessory' })).toMatchObject({
        action: 'reduce',
        adjustmentPercent: -3.5,
      });

      const twoHardWithMiss = [
        buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9, plannedReps: 10, actualReps: 10 }),
        buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 9, plannedReps: 10, actualReps: 9 }),
      ];
      expect(getSetLoadGuidance(twoHardWithMiss, { exerciseRole: 'accessory' })).toMatchObject({
        action: 'stop',
        adjustmentPercent: -7.5,
      });

      const twoHardAtRpe10 = [
        buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9 }),
        buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 10 }),
      ];
      expect(getSetLoadGuidance(twoHardAtRpe10, { exerciseRole: 'accessory' })).toMatchObject({
        action: 'stop',
        adjustmentPercent: -7.5,
      });
    });

    it('allows RPE 9.5 on test singles but stops at RPE 10 or peak overshoot', () => {
      const testSingle95 = [buildSet({ plannedReps: 1, actualReps: 1, actualRpe: 9.5 })];
      expect(getSetLoadGuidance(testSingle95, { currentPhase: 'test', exerciseRole: 'competition' })).toMatchObject({
        action: 'hold',
        adjustmentPercent: 0,
      });

      const testSingle10 = [buildSet({ plannedReps: 1, actualReps: 1, actualRpe: 10 })];
      expect(getSetLoadGuidance(testSingle10, { currentPhase: 'test', exerciseRole: 'competition' })).toMatchObject({
        action: 'stop',
        adjustmentPercent: -7.5,
      });

      const peakSingle95 = [buildSet({ plannedReps: 1, actualReps: 1, actualRpe: 9.5 })];
      expect(getSetLoadGuidance(peakSingle95, { currentPhase: 'peak', exerciseRole: 'competition' })).toMatchObject({
        action: 'stop',
        adjustmentPercent: -7.5,
      });
    });
  });

  describe('REDUCE, ADD, HOLD, and phase rules', () => {
    it('reduces by -5 on 1-rep deficit or >= 1.5 RPE overshoot', () => {
      expect(
        getSetLoadGuidance([buildSet({ plannedReps: 5, actualReps: 4, plannedRpe: 8, actualRpe: 8.5 })]),
      ).toMatchObject({ action: 'reduce', severity: 'warning', adjustmentPercent: -5 });

      expect(
        getSetLoadGuidance([buildSet({ plannedRpe: 7.5, actualRpe: 9 })]),
      ).toMatchObject({ action: 'reduce', severity: 'warning', adjustmentPercent: -5 });
    });

    it('triggers exact 1.0 RPE overshoot boundary at -3.5%', () => {
      expect(
        getSetLoadGuidance([buildSet({ plannedRpe: 8, actualRpe: 9 })]),
      ).toMatchObject({ action: 'reduce', severity: 'warning', adjustmentPercent: -3.5 });
    });

    it('falls through to hold for accessory with no plannedRpe when overshoot is 1.0 and RPE <= 9.5', () => {
      expect(
        getSetLoadGuidance([buildSet({ actualRpe: 9 })], {
          exerciseRole: 'accessory',
          currentPhase: 'intensification',
        }),
      ).toMatchObject({ action: 'hold', severity: 'info', adjustmentPercent: 0 });
    });

    it('triggers exact 1.0 RPE undershoot boundary and differentiates 1.5+ for main vs accessory', () => {
      expect(
        getSetLoadGuidance([buildSet({ plannedRpe: 8, actualRpe: 7 })]),
      ).toMatchObject({ action: 'add', severity: 'info', adjustmentPercent: 2.5 });

      expect(
        getSetLoadGuidance([buildSet({ plannedRpe: 8, actualRpe: 6.5 })], { exerciseRole: 'competition' }),
      ).toMatchObject({ action: 'add', severity: 'info', adjustmentPercent: 3.5 });

      const accessoryAdd = getSetLoadGuidance([buildSet({ plannedRpe: 8, actualRpe: 6.5 })], {
        exerciseRole: 'accessory',
      });
      expect(accessoryAdd).toMatchObject({ action: 'add', severity: 'info', adjustmentPercent: 2.5 });
      expect(accessoryAdd?.message.toLowerCase()).toContain('double progression');
    });

    it('never recommends adding weight during deload phase', () => {
      const deloadGuidance = getSetLoadGuidance([buildSet({ plannedRpe: 7, actualRpe: 5 })], {
        currentPhase: 'deload',
      });

      expect(deloadGuidance).toMatchObject({
        action: 'hold',
        severity: 'info',
        adjustmentPercent: 0,
      });
      expect(deloadGuidance?.message.toLowerCase()).toContain('deload');
    });

    it('holds when set lands within 1.0 RPE of target', () => {
      expect(
        getSetLoadGuidance([buildSet({ plannedRpe: 8, actualRpe: 8.5 })]),
      ).toMatchObject({ action: 'hold', severity: 'info', adjustmentPercent: 0 });
    });
  });

  describe('rep-deficit ordering and VBT / technique performance evidence', () => {
    it('prioritizes missed reps on the latest set even when latest set omitted actualRpe after an earlier light set', () => {
      const setsTwoMissed = [
        buildSet({ id: '1', setNumber: 1, plannedReps: 5, actualReps: 5, plannedRpe: 8, actualRpe: 6.5 }),
        buildSet({ id: '2', setNumber: 2, plannedReps: 5, actualReps: 3, actualRpe: undefined }),
      ];
      expect(getSetLoadGuidance(setsTwoMissed, { exerciseRole: 'competition' })).toMatchObject({
        action: 'stop',
        severity: 'alert',
        adjustmentPercent: -7.5,
      });

      const setsOneMissed = [
        buildSet({ id: '1', setNumber: 1, plannedReps: 5, actualReps: 5, plannedRpe: 8, actualRpe: 6.5 }),
        buildSet({ id: '2', setNumber: 2, plannedReps: 5, actualReps: 4, actualRpe: undefined }),
      ];
      expect(getSetLoadGuidance(setsOneMissed, { exerciseRole: 'competition' })).toMatchObject({
        action: 'reduce',
        severity: 'warning',
        adjustmentPercent: -5,
      });
    });

    it('blocks aggressive load progression when velocity loss >= 25% even if athlete-reported RPE is low', () => {
      const lightRpeSet = [buildSet({ plannedRpe: 8, actualRpe: 6.5 })];
      const guidance = getSetLoadGuidance(lightRpeSet, {
        exerciseRole: 'competition',
        performanceEvidence: {
          velocityLossPct: 26,
          avgConfidence: 0.85,
        },
      });

      expect(guidance).toMatchObject({
        action: 'hold',
        severity: 'info',
        adjustmentPercent: 0,
        evidenceReason: 'velocity_loss',
      });
    });

    it('blocks load progression and surfaces a technique cue when forward_lean / insufficient_depth triggers', () => {
      const lightRpeSet = [buildSet({ plannedRpe: 8, actualRpe: 6.5 })];

      const forwardLean = getSetLoadGuidance(lightRpeSet, {
        exerciseRole: 'competition',
        performanceEvidence: {
          velocityLossPct: 12,
          avgConfidence: 0.88,
          flags: ['forward_lean'],
        },
      });
      expect(forwardLean).toMatchObject({
        action: 'hold',
        adjustmentPercent: 0,
        evidenceReason: 'technique_flag',
      });

      const shallowDepth = getSetLoadGuidance(lightRpeSet, {
        exerciseRole: 'competition',
        performanceEvidence: {
          depthPassed: false,
          avgConfidence: 0.82,
        },
      });
      expect(shallowDepth).toMatchObject({
        action: 'hold',
        adjustmentPercent: 0,
        evidenceReason: 'technique_flag',
      });
    });

    it('reduces load by -5% when severe velocity loss (>= 30%) or combined VL + technique breakdown occur', () => {
      const normalSet = [buildSet({ plannedRpe: 8, actualRpe: 7.5 })];

      expect(
        getSetLoadGuidance(normalSet, {
          performanceEvidence: { velocityLossPct: 32, avgConfidence: 0.9 },
        }),
      ).toMatchObject({
        action: 'reduce',
        severity: 'warning',
        adjustmentPercent: -5,
        evidenceReason: 'velocity_loss',
      });

      expect(
        getSetLoadGuidance(normalSet, {
          performanceEvidence: {
            velocityLossPct: 26,
            avgConfidence: 0.85,
            flags: ['asymmetry'],
          },
        }),
      ).toMatchObject({
        action: 'reduce',
        severity: 'warning',
        adjustmentPercent: -5,
        evidenceReason: 'velocity_and_technique',
      });
    });

    it('ignores low-confidence VBT evidence (< 0.55) so noisy tracking does not override normal RPE guidance', () => {
      const lightRpeSet = [buildSet({ plannedRpe: 8, actualRpe: 6.5 })];

      expect(
        getSetLoadGuidance(lightRpeSet, {
          exerciseRole: 'competition',
          performanceEvidence: {
            velocityLossPct: 35,
            flags: ['forward_lean', 'butt_wink'],
            avgConfidence: 0.42,
          },
        }),
      ).toMatchObject({
        action: 'add',
        adjustmentPercent: 3.5,
      });
    });

    it('builds SetPerformanceEvidence cleanly from a SetFormAnalysisRecord', () => {
      const record: Partial<SetFormAnalysisRecord> = {
        velocityLossPct: 27,
        firstRepMcvMs: 0.62,
        lastRepMcvMs: 0.45,
        depthPassRate: 0.6,
        avgTorsoLeanDeg: 58,
        avgConfidence: 0.84,
        flagSummary: { shallow_depth: 2, good_morning: 1 },
      };

      const evidence = buildSetPerformanceEvidence(record);
      expect(evidence).toMatchObject({
        velocityLossPct: 27,
        depthPassed: false,
        forwardLeanSeverity: 'moderate',
        avgConfidence: 0.84,
      });
      expect(evidence?.flags).toEqual(expect.arrayContaining(['shallow_depth', 'good_morning']));
    });
  });
});
