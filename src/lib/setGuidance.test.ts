import { describe, expect, it } from '@jest/globals';

import type { WorkoutSet } from '@/src/domain/types';
import { getPhaseDefaultTargetRpe, getSetLoadGuidance } from '@/src/lib/setGuidance';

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
});
